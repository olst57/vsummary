@echo off
setlocal EnableExtensions

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
cd /d "%ROOT%"
if not exist "%ROOT%\.env" copy /y "%ROOT%\.env.example" "%ROOT%\.env" >nul
set "VSUMMARY_DATA=%ROOT%\.vsummary"
set "HF_HOME=%VSUMMARY_DATA%\cache\huggingface"
set "HUGGINGFACE_HUB_CACHE=%VSUMMARY_DATA%\cache\huggingface\hub"
set "PYTHONPATH=%ROOT%\src"

rem Build PATH in PowerShell to avoid cmd.exe 8191-char truncation (#84) and DelayedExpansion '!' corruption.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -Command ^
  "$root = $env:ROOT; " ^
  "$prepend = @((Join-Path $root 'runtime'), (Join-Path $root 'runtime\Library\bin'), (Join-Path $root 'runtime\Scripts')); " ^
  "$nvRoot = Join-Path $root 'runtime\Lib\site-packages\nvidia'; " ^
  "if (Test-Path -LiteralPath $nvRoot -PathType Container) { " ^
  "  Get-ChildItem -LiteralPath $nvRoot -Directory | ForEach-Object { " ^
  "    $bin = Join-Path $_.FullName 'bin'; " ^
  "    if (Test-Path -LiteralPath $bin -PathType Container) { $prepend += $bin } " ^
  "  } " ^
  "}; " ^
  "$env:Path = ($prepend -join ';') + ';' + $env:Path; " ^
  "$openJob = Start-Job -ScriptBlock { " ^
  "  for ($i = 0; $i -lt 90; $i++) { " ^
  "    try { Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:4173/api/health' -TimeoutSec 2 | Out-Null; Start-Process 'http://127.0.0.1:4173'; break } catch { Start-Sleep -Seconds 1 } " ^
  "  } " ^
  "}; " ^
  "try { & (Join-Path $root 'runtime\python.exe') -m backend.local.http.server --host 127.0.0.1 --port 4173 --managed-mysql-home (Join-Path $root 'runtime\mysql') --managed-data-root $env:VSUMMARY_DATA; exit $LASTEXITCODE } finally { Stop-Job $openJob -ErrorAction SilentlyContinue; Remove-Job $openJob -Force -ErrorAction SilentlyContinue }"
if errorlevel 1 pause
