<#
.SYNOPSIS
Builds the four modular runtime add-on archives (rag-cpu, rag-gpu-cu12, asr-cpu, asr-gpu-cu12)
and generates runtime-addons-manifest.json + SHA256SUMS.txt.

.DESCRIPTION
- Keeps every included module intact (zero internal trimming; only cleans __pycache__, *.pdb, *.pyc, *.lib).
- Each add-on is self-contained on top of the Cloud-Lite base package:
  * rag-cpu:       fastembed + onnxruntime (CPU)
  * rag-gpu-cu12:  fastembed + onnxruntime-gpu (CUDA 12) + nvidia.{cublas,cudnn,cuda_runtime,cuda_nvrtc,cufft,curand,nvjitlink}
  * asr-cpu:       faster-whisper + ctranslate2 + av (with av.libs) + onnxruntime (CPU for Silero VAD)
  * asr-gpu-cu12:  faster-whisper + ctranslate2 + av (with av.libs) + onnxruntime (CPU for Silero VAD)
                   + nvidia.cublas + nvidia.cudnn + nvidia.cuda_runtime
- By default uses pip (--no-deps --only-binary=:all:) for the lightweight CPU onnxruntime + fastembed wheels
  so rag-cpu and asr-cpu stay small and avoid CUDA DLL conflicts; pass -OfflineFromBase to cut strictly from
  BaseRuntime without network access.
- Optionally verifies every archive by mounting it via backend.local.runtime_addons_loader in a fresh
  Cloud-Lite Python subprocess.
#>

param(
    [string]$AddonVersion = "1.0.0",
    [string]$BaseRuntime = "D:\AIProgram\vsummary-full-gpu-v0.6.6\runtime",
    [string]$LitePython = "",
    [string]$OutputDir = "temp/packs/addons",
    [string]$BaseUrl = "",
    [switch]$OfflineFromBase,
    [switch]$SkipVerify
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

function Copy-TopLevelPackage([string]$SourceSitePackages, [string]$DestSitePackages, [string[]]$Patterns) {
    foreach ($dir in Get-ChildItem -LiteralPath $SourceSitePackages -Directory) {
        $matched = $false
        foreach ($pat in $Patterns) {
            if ($dir.Name -like $pat) {
                $matched = $true
                break
            }
        }
        if ($matched) {
            $dst = Join-Path $DestSitePackages $dir.Name
            & robocopy $dir.FullName $dst /E /MT:16 /R:2 /W:1 /NFL /NDL /NJH /NJS /NP /XF *.pdb *.pyc *.lib /XD __pycache__ | Out-Null
            if ($LASTEXITCODE -ge 8) {
                throw "robocopy failed for $($dir.FullName) ($LASTEXITCODE)"
            }
        }
    }
}

function Clean-StagingJunk([string]$Dir) {
    Get-ChildItem -LiteralPath $Dir -Recurse -Directory -Filter "__pycache__" -ErrorAction SilentlyContinue |
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    Get-ChildItem -LiteralPath $Dir -Recurse -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Extension -in @(".pdb", ".pyc", ".lib") } |
        Remove-Item -Force -ErrorAction SilentlyContinue
}

function New-AddonZip([string]$PythonExe, [string]$StageDir, [string]$ZipPath) {
    $code = @'
import os, sys, zipfile
from pathlib import Path
stage = Path(sys.argv[1])
zip_path = Path(sys.argv[2])
if zip_path.exists():
    zip_path.unlink()
count = 0
with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for root, dirs, files in os.walk(stage):
        dirs.sort()
        files.sort()
        for fname in files:
            full = Path(root) / fname
            rel = full.relative_to(stage).as_posix()
            zf.write(full, rel)
            count += 1
if count == 0:
    raise RuntimeError(f'No files found to archive under {stage}')
print(f'ADDON_ZIP_FILES={count}')
'@
    & $PythonExe -c $code $StageDir $ZipPath
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to archive addon zip: $ZipPath"
    }
}

$ResolvedBaseRuntime = Resolve-RepoPath $BaseRuntime
$BasePython = Join-Path $ResolvedBaseRuntime "python.exe"
$BaseSitePackages = Join-Path $ResolvedBaseRuntime "Lib\site-packages"
if (-not (Test-Path -LiteralPath $BasePython -PathType Leaf)) {
    throw "BaseRuntime python.exe not found: $BasePython"
}

$AbiCode = "import sys, sysconfig; print('cp%d%d-%s' % (sys.version_info.major, sys.version_info.minor, sysconfig.get_platform().replace('-', '_').lower()))"
$PythonAbi = (& $BasePython -c $AbiCode).Trim()
if ([string]::IsNullOrWhiteSpace($PythonAbi)) {
    throw "Could not determine Python ABI from $BasePython"
}

$ResolvedOutputDir = Resolve-RepoPath $OutputDir
New-Item -ItemType Directory -Force -Path $ResolvedOutputDir | Out-Null

$StageRoot = Join-Path $RepoRoot "temp\addon-stage-$AddonVersion"
if (Test-Path -LiteralPath $StageRoot) {
    Remove-Item -LiteralPath $StageRoot -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $StageRoot | Out-Null

try {
    # Prepare pure-CPU onnxruntime + fastembed staging source (shared by rag-cpu and ASR Silero VAD)
    $CpuOrtStage = Join-Path $StageRoot "_cpu_ort"
    New-Item -ItemType Directory -Force -Path $CpuOrtStage | Out-Null
    $CpuFastembedStage = Join-Path $StageRoot "_cpu_fastembed"
    New-Item -ItemType Directory -Force -Path $CpuFastembedStage | Out-Null

    if (-not $OfflineFromBase) {
        Write-Host "== Downloading pure-CPU onnxruntime and fastembed wheels (no-deps, binary only) =="
        & $BasePython -m pip install --no-cache-dir --no-deps --only-binary=:all: --target $CpuOrtStage "onnxruntime>=1.20,<1.25"
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to download pure-CPU onnxruntime wheel (exit $LASTEXITCODE); refusing to contaminate CPU addons with BaseRuntime onnxruntime-gpu. Pass -OfflineFromBase explicitly if building offline from a CPU base runtime."
        }
        & $BasePython -m pip install --no-cache-dir --no-deps --only-binary=:all: --target $CpuFastembedStage "fastembed==0.9.1"
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to download pure-CPU fastembed wheel (exit $LASTEXITCODE); refusing to fall back to BaseRuntime fastembed_gpu. Pass -OfflineFromBase explicitly if building offline from a CPU base runtime."
        }
    }
    else {
        Write-Host "== Offline mode: cutting onnxruntime & fastembed from BaseRuntime =="
        Copy-TopLevelPackage $BaseSitePackages $CpuOrtStage @("onnxruntime", "onnxruntime-*.dist-info", "onnxruntime_gpu-*.dist-info")
        Copy-TopLevelPackage $BaseSitePackages $CpuFastembedStage @("fastembed", "fastembed-*.dist-info", "fastembed_gpu-*.dist-info")
    }
    Clean-StagingJunk $CpuOrtStage
    Clean-StagingJunk $CpuFastembedStage

    # 1. Stage rag-cpu
    Write-Host "== Staging addon: rag-cpu =="
    $RagStage = Join-Path $StageRoot "rag-cpu"
    $RagSite = Join-Path $RagStage "site-packages"
    New-Item -ItemType Directory -Force -Path $RagSite | Out-Null
    & robocopy $CpuFastembedStage $RagSite /E /MT:8 /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy rag-cpu fastembed failed" }
    & robocopy $CpuOrtStage $RagSite /E /MT:8 /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy rag-cpu onnxruntime failed" }
    Clean-StagingJunk $RagStage

    # 2. Stage rag-gpu-cu12 (intact fastembed + onnxruntime-gpu + CUDA 12 DLLs for Embedding & BGE Reranker)
    Write-Host "== Staging addon: rag-gpu-cu12 =="
    $RagGpuStage = Join-Path $StageRoot "rag-gpu-cu12"
    $RagGpuSite = Join-Path $RagGpuStage "site-packages"
    New-Item -ItemType Directory -Force -Path $RagGpuSite | Out-Null
    Copy-TopLevelPackage $BaseSitePackages $RagGpuSite @(
        "fastembed", "fastembed_gpu-*.dist-info", "fastembed-*.dist-info",
        "onnxruntime", "onnxruntime_gpu-*.dist-info"
    )
    $BaseNvidia = Join-Path $BaseSitePackages "nvidia"
    $RagGpuNvidia = Join-Path $RagGpuSite "nvidia"
    New-Item -ItemType Directory -Force -Path $RagGpuNvidia | Out-Null
    foreach ($nvSub in @("cublas", "cudnn", "cuda_runtime", "cuda_nvrtc", "cufft", "curand", "nvjitlink")) {
        $srcSub = Join-Path $BaseNvidia $nvSub
        if (-not (Test-Path -LiteralPath $srcSub -PathType Container)) {
            throw "Missing required CUDA 12 subpackage for rag-gpu-cu12 in BaseRuntime: $srcSub"
        }
        & robocopy $srcSub (Join-Path $RagGpuNvidia $nvSub) /E /MT:16 /R:2 /W:1 /NFL /NDL /NJH /NJS /NP /XF *.pdb *.pyc *.lib /XD __pycache__ | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "robocopy rag-gpu-cu12 nvidia/$nvSub failed" }
    }
    Copy-TopLevelPackage $BaseSitePackages $RagGpuSite @(
        "nvidia_cublas_cu12-*.dist-info",
        "nvidia_cudnn_cu12-*.dist-info",
        "nvidia_cuda_runtime_cu12-*.dist-info",
        "nvidia_cuda_nvrtc_cu12-*.dist-info",
        "nvidia_cufft_cu12-*.dist-info",
        "nvidia_curand_cu12-*.dist-info",
        "nvidia_nvjitlink_cu12-*.dist-info"
    )
    Clean-StagingJunk $RagGpuStage

    # 3. Stage asr-cpu
    Write-Host "== Staging addon: asr-cpu =="
    $AsrCpuStage = Join-Path $StageRoot "asr-cpu"
    $AsrCpuSite = Join-Path $AsrCpuStage "site-packages"
    New-Item -ItemType Directory -Force -Path $AsrCpuSite | Out-Null
    Copy-TopLevelPackage $BaseSitePackages $AsrCpuSite @(
        "faster_whisper", "faster_whisper-*.dist-info",
        "ctranslate2", "ctranslate2-*.dist-info",
        "av", "av.libs", "av-*.dist-info"
    )
    & robocopy $CpuOrtStage $AsrCpuSite /E /MT:8 /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy asr-cpu onnxruntime failed" }
    Clean-StagingJunk $AsrCpuStage

    # 4. Stage asr-gpu-cu12 (includes intact cublas + cudnn + cuda_runtime for ctranslate2 CUDA 12)
    Write-Host "== Staging addon: asr-gpu-cu12 =="
    $AsrGpuStage = Join-Path $StageRoot "asr-gpu-cu12"
    $AsrGpuSite = Join-Path $AsrGpuStage "site-packages"
    New-Item -ItemType Directory -Force -Path $AsrGpuSite | Out-Null
    & robocopy $AsrCpuSite $AsrGpuSite /E /MT:16 /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy asr-gpu base failed" }

    $DestNvidia = Join-Path $AsrGpuSite "nvidia"
    New-Item -ItemType Directory -Force -Path $DestNvidia | Out-Null
    foreach ($nvSub in @("cublas", "cudnn", "cuda_runtime")) {
        $srcSub = Join-Path $BaseNvidia $nvSub
        if (-not (Test-Path -LiteralPath $srcSub -PathType Container)) {
            throw "Missing required CUDA 12 subpackage in BaseRuntime: $srcSub"
        }
        & robocopy $srcSub (Join-Path $DestNvidia $nvSub) /E /MT:16 /R:2 /W:1 /NFL /NDL /NJH /NJS /NP /XF *.pdb *.pyc *.lib /XD __pycache__ | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "robocopy nvidia/$nvSub failed" }
    }
    Copy-TopLevelPackage $BaseSitePackages $AsrGpuSite @(
        "nvidia_cublas_cu12-*.dist-info",
        "nvidia_cudnn_cu12-*.dist-info",
        "nvidia_cuda_runtime_cu12-*.dist-info"
    )
    Clean-StagingJunk $AsrGpuStage

    # Archive all 4 addons and build manifest entries
    $Specs = @(
        @{
            id = "rag-cpu"
            name = "本地知识检索运行时 (CPU)"
            description = "FastEmbed 向量化与 BGE 重排（ONNX Runtime CPU，免显卡）"
            accelerator = "cpu"
            min_driver = $null
            provides = @("fastembed", "onnxruntime")
            conflicts = @("rag-gpu-cu12")
            stage = $RagStage
            verify_imports = @("fastembed", "onnxruntime", "fastembed.TextEmbedding")
        },
        @{
            id = "rag-gpu-cu12"
            name = "本地知识检索加速运行时 (NVIDIA CUDA 12)"
            description = "FastEmbed + ONNX Runtime GPU 加速（本地 Embedding 向量化与 BGE 重排均走 CUDA 12）"
            accelerator = "nvidia"
            min_driver = "525.60"
            provides = @("fastembed", "onnxruntime", "nvidia.cublas", "nvidia.cudnn", "nvidia.cufft", "nvidia.curand", "nvidia.cuda_nvrtc")
            conflicts = @("rag-cpu")
            stage = $RagGpuStage
            verify_imports = @("fastembed", "onnxruntime", "nvidia.cublas", "nvidia.cudnn", "nvidia.cufft", "nvidia.curand", "nvidia.cuda_nvrtc")
        },
        @{
            id = "asr-cpu"
            name = "本地语音转写运行时 (CPU)"
            description = "Faster-Whisper CPU 语音转写（ctranslate2 + av + Silero VAD）"
            accelerator = "cpu"
            min_driver = $null
            provides = @("faster_whisper", "ctranslate2", "av")
            conflicts = @("asr-gpu-cu12")
            stage = $AsrCpuStage
            verify_imports = @("faster_whisper", "faster_whisper.vad", "ctranslate2", "av", "onnxruntime")
        },
        @{
            id = "asr-gpu-cu12"
            name = "本地语音转写加速运行时 (NVIDIA CUDA 12)"
            description = "Faster-Whisper NVIDIA GPU 加速转写（含 CUDA 12 cuBLAS / cuDNN 运行库）"
            accelerator = "nvidia"
            min_driver = "525.60"
            provides = @("faster_whisper", "ctranslate2", "av", "nvidia.cublas", "nvidia.cudnn")
            conflicts = @("asr-cpu")
            stage = $AsrGpuStage
            verify_imports = @("faster_whisper", "faster_whisper.vad", "ctranslate2", "av", "onnxruntime", "nvidia.cublas", "nvidia.cudnn")
        }
    )

    $ManifestAddons = New-Object System.Collections.Generic.List[hashtable]
    $SumLines = New-Object System.Collections.Generic.List[string]

    foreach ($spec in $Specs) {
        $fileName = "vsummary-addon-$($spec.id)-$PythonAbi-v$AddonVersion.zip"
        $zipPath = Join-Path $ResolvedOutputDir $fileName
        Write-Host "== Archiving $fileName =="
        New-AddonZip -PythonExe $BasePython -StageDir $spec.stage -ZipPath $zipPath
        $item = Get-Item -LiteralPath $zipPath
        $sha = Get-Sha256 $zipPath
        Write-Host ("   {0}: {1:N1} MB  sha256={2}" -f $fileName, ($item.Length / 1MB), $sha)
        $SumLines.Add("$sha  $fileName")

        $url = if ([string]::IsNullOrWhiteSpace($BaseUrl)) {
            ([System.Uri]::new($zipPath)).AbsoluteUri
        }
        else {
            "$($BaseUrl.TrimEnd('/'))/$fileName"
        }

        $entry = [ordered]@{
            id = $spec.id
            name = $spec.name
            description = $spec.description
            version = $AddonVersion
            accelerator = $spec.accelerator
            size_bytes = [int64]$item.Length
            sha256 = $sha
            url = $url
            mirrors = @()
            provides = $spec.provides
            conflicts = $spec.conflicts
        }
        if ($null -ne $spec.min_driver) {
            $entry["min_driver"] = $spec.min_driver
        }
        $ManifestAddons.Add($entry)
    }

    $ManifestObj = [ordered]@{
        schema_version = 1
        python_abi = $PythonAbi
        addons = @($ManifestAddons)
    }
    $ManifestPath = Join-Path $ResolvedOutputDir "runtime-addons-manifest.json"
    $ManifestJson = ($ManifestObj | ConvertTo-Json -Depth 6) + "`n"
    [System.IO.File]::WriteAllText($ManifestPath, $ManifestJson, (New-Object System.Text.UTF8Encoding($false)))

    $SumsPath = Join-Path $ResolvedOutputDir "SHA256SUMS.txt"
    [System.IO.File]::WriteAllText($SumsPath, (($SumLines -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))

    Write-Host ("Manifest:   {0}" -f $ManifestPath)
    Write-Host ("Checksums:  {0}" -f $SumsPath)

    # Optional isolated import verification against Cloud-Lite Python
    if (-not $SkipVerify -and -not [string]::IsNullOrWhiteSpace($LitePython)) {
        $ResolvedLitePython = Resolve-RepoPath $LitePython
        if (-not (Test-Path -LiteralPath $ResolvedLitePython -PathType Leaf)) {
            throw "LitePython not found for verification: $ResolvedLitePython"
        }
        Write-Host "== Verifying all 4 add-on archives against Cloud-Lite Python =="
        $VerifyCode = @'
import importlib, json, os, shutil, subprocess, sys, tempfile, urllib.parse, urllib.request, zipfile
from pathlib import Path

repo_src = Path(sys.argv[1])
manifest_path = Path(sys.argv[2])
output_dir = Path(sys.argv[3])
sys.path.insert(0, str(repo_src))

from backend.local.runtime_addons_loader import addons_abi_dir, bootstrap_runtime_addons, write_installed_state

manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
abi = manifest['python_abi']

verify_map = {
    'rag-cpu': ['fastembed', 'onnxruntime'],
    'rag-gpu-cu12': ['fastembed', 'onnxruntime'],
    'asr-cpu': ['faster_whisper', 'faster_whisper.vad', 'ctranslate2', 'av', 'onnxruntime'],
    'asr-gpu-cu12': ['faster_whisper', 'faster_whisper.vad', 'ctranslate2', 'av', 'onnxruntime'],
}

for addon in manifest['addons']:
    aid = addon['id']
    url = addon['url']
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme == 'file':
        zip_path = Path(urllib.request.url2pathname(parsed.path))
    elif parsed.scheme in ('http', 'https'):
        zip_path = output_dir / Path(urllib.parse.unquote(parsed.path)).name
    else:
        zip_path = Path(url)
    tmp_root = Path(tempfile.mkdtemp(prefix=f'addon-verify-{aid}-', dir=str(repo_src.parent / 'temp')))
    try:
        abi_dir = addons_abi_dir(tmp_root, abi)
        target = abi_dir / aid
        target.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(zip_path) as zf:
            zf.extractall(target)
        write_installed_state(abi_dir, {
            'schema_version': 1,
            'python_abi': abi,
            'addons': {aid: {'id': aid, 'version': addon['version'], 'provides': addon['provides']}},
            'pending_delete': [],
        })
        mods_json = json.dumps(verify_map[aid])
        probe = f'''
import json, sys
from pathlib import Path
sys.path.insert(0, {str(repo_src)!r})
from backend.local.runtime_addons_loader import bootstrap_runtime_addons
res = bootstrap_runtime_addons(data_root=Path({str(tmp_root)!r}), abi={abi!r})
assert [m.id for m in res.mounted] == [{aid!r}], res
for mod in {mods_json}:
    __import__(mod)
print('VERIFY_OK', {aid!r}, 'dll_dirs=', len(res.mounted[0].dll_dirs))
'''
        r = subprocess.run([sys.executable, '-c', probe], capture_output=True, text=True, check=False)
        if r.returncode != 0 or 'VERIFY_OK' not in r.stdout:
            raise RuntimeError(f'Addon {aid} verification failed:\nSTDOUT:\n{r.stdout}\nSTDERR:\n{r.stderr}')
        print('[OK]', r.stdout.strip())
    finally:
        shutil.rmtree(tmp_root, ignore_errors=True)
'@
        & $ResolvedLitePython -c $VerifyCode (Join-Path $RepoRoot "src") $ManifestPath $ResolvedOutputDir
        if ($LASTEXITCODE -ne 0) {
            throw "Addon verification against Cloud-Lite Python failed ($LASTEXITCODE)"
        }
    }
}
finally {
    if (Test-Path -LiteralPath $StageRoot) {
        Remove-Item -LiteralPath $StageRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Write-Host "BUILD_RUNTIME_ADDONS_DONE"
