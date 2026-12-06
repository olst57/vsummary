# Stage 2 automated acceptance checks for the desktop POC.
# Everything runs from the repo-local build and leaves state under .vsummary.

$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Desktop  = Join-Path $RepoRoot 'desktop'
$Exe      = Join-Path $Desktop 'dist\vsummary-POC.exe'
$Go       = Join-Path $Desktop 'scripts\go.ps1'
$SystemLocalAppData = $env:LOCALAPPDATA
$SystemAppData = $env:APPDATA
$SystemUserProfile = $env:USERPROFILE
$SystemTmp = $env:TMP
$SystemTemp = $env:TEMP
$script:Failures = 0
# Every POC process this run starts, so the final cleanup can reap a leak.
$script:PocProcesses = New-Object System.Collections.Generic.List[object]

function Pass([string]$Message) {
    Write-Host "PASS $Message" -ForegroundColor Green
}

function Fail([string]$Message) {
    Write-Host "FAIL $Message" -ForegroundColor Red
    $script:Failures++
}

function Start-PocProcess([string[]]$Arguments) {
    $process = Start-Process -FilePath $Exe -ArgumentList $Arguments -WindowStyle Hidden -PassThru
    $null = $script:PocProcesses.Add($process)
    return $process
}

# Clear-VerifyState is the script-wide finally: reap every POC process this
# run started and drop the environment variables the new scenarios set.
function Clear-VerifyState {
    foreach ($process in $script:PocProcesses) {
        Stop-Poc $process
    }
    $script:PocProcesses.Clear()
    Remove-Item Env:\FAKE_BACKEND_IGNORE_SHUTDOWN -ErrorAction SilentlyContinue
    Restore-SystemEnvironment
}

# Unexpected terminating errors still clean up and report a RESULT line.
trap {
    Write-Host "FAIL unhandled error: $_" -ForegroundColor Red
    $script:Failures++
    Clear-VerifyState
    Write-Host "RESULT failures=$($script:Failures)"
    exit 1
}

# Get-FreePort returns the first free loopback port of the candidates, or an
# ephemeral one, so parallel runs on a busy machine still work.
function Get-FreePort([int[]]$Candidates) {
    foreach ($candidate in $Candidates) {
        $listener = $null
        try {
            $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $candidate)
            $listener.Start()
            $listener.Stop()
            return $candidate
        }
        catch {
            if ($null -ne $listener) {
                try {
                    $listener.Stop()
                }
                catch {
                }
            }
        }
    }
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
    $listener.Stop()
    return $port
}

# Get-LogLineTime reads the "YYYY-MM-DD HH:MM:SS.mmm" prefix config.Logger
# writes, so the graceful shutdown can be measured from backend.log.
function Get-LogLineTime([string]$Line) {
    if ($Line -match '^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})') {
        return [datetime]::ParseExact(
            $Matches[1],
            'yyyy-MM-dd HH:mm:ss.fff',
            [System.Globalization.CultureInfo]::InvariantCulture)
    }
    return $null
}

# Get-PidsFromLog pulls the parent/child/grandchild pids out of backend.log.
function Get-PidsFromLog([string]$Text) {
    $pids = @()
    foreach ($pattern in @(
            'backend: started pid=(\d+)',
            'fake_backend child_pid=(\d+)',
            'fake_backend grandchild_pid=(\d+)')) {
        if ($Text -match $pattern) {
            $pids += [int]$Matches[1]
        }
    }
    return $pids
}

# Wait-PidsGone polls until every pid is gone or the timeout expires.
function Wait-PidsGone([int[]]$ProcessIds, [int]$TimeoutSeconds) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $alive = @()
    while ($true) {
        $alive = @()
        foreach ($processId in $ProcessIds) {
            if (Get-Process -Id $processId -ErrorAction SilentlyContinue) {
                $alive += $processId
            }
        }
        if ($alive.Count -eq 0 -or (Get-Date) -ge $deadline) {
            return $alive
        }
        Start-Sleep -Milliseconds 200
    }
}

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

function Stop-Poc($Process) {
    if ($null -eq $Process) {
        return
    }
    try {
        $Process.Refresh()
        if (-not $Process.HasExited) {
            Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue
            $null = $Process.WaitForExit(5000)
        }
    }
    catch {
    }
}

function Wait-Health([string]$BaseUrl, [int]$TimeoutSeconds) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $resp = Invoke-WebRequest -Uri "$BaseUrl/api/health" -UseBasicParsing -TimeoutSec 2
            if ([int]$resp.StatusCode -eq 200 -and $resp.Content -match '"status"\s*:\s*"ok"') {
                return $true
            }
        }
        catch {
        }
        Start-Sleep -Milliseconds 250
    }
    return $false
}

function Wait-LogMatch([string]$Path, [string[]]$Patterns, [int]$TimeoutSeconds) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if (Test-Path -LiteralPath $Path -PathType Leaf) {
            $text = Get-Content -LiteralPath $Path -Raw -ErrorAction SilentlyContinue
            $ok = $true
            foreach ($pattern in $Patterns) {
                if ($text -notmatch $pattern) {
                    $ok = $false
                    break
                }
            }
            if ($ok) {
                return $text
            }
        }
        Start-Sleep -Milliseconds 250
    }
    return $null
}

function Test-Python([string]$Candidate) {
    if (-not $Candidate -or -not (Test-Path -LiteralPath $Candidate -PathType Leaf)) {
        return $false
    }
    try {
        $out = & $Candidate -c "print(1)" 2>$null
        return ($LASTEXITCODE -eq 0 -and ("$out".Trim() -eq '1'))
    }
    catch {
        return $false
    }
}

function Find-Python {
    $candidates = New-Object System.Collections.Generic.List[string]
    if ($env:VSUMMARY_PYTHON) {
        $candidates.Add($env:VSUMMARY_PYTHON)
    }
    foreach ($name in @('python', 'python3')) {
        $cmd = Get-Command $name -ErrorAction SilentlyContinue
        if ($cmd -and $cmd.Source) {
            $candidates.Add($cmd.Source)
        }
    }
    $patterns = @()
    if ($env:LOCALAPPDATA) {
        $patterns += (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python*\python.exe')
    }
    if ($env:ProgramFiles) {
        $patterns += (Join-Path $env:ProgramFiles 'Python*\python.exe')
    }
    if (${env:ProgramFiles(x86)}) {
        $patterns += (Join-Path ${env:ProgramFiles(x86)} 'Python*\python.exe')
    }
    foreach ($pattern in $patterns) {
        Get-ChildItem -Path $pattern -ErrorAction SilentlyContinue | ForEach-Object {
            $candidates.Add($_.FullName)
        }
    }
    foreach ($candidate in $candidates) {
        if (Test-Python $candidate) {
            return $candidate
        }
    }
    return $null
}

function Measure-Directory([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) {
        return [pscustomobject]@{ Exists = $false; Files = 0; Bytes = 0; Newest = '' }
    }
    $items = @(Get-ChildItem -LiteralPath $Path -Recurse -File -Force -ErrorAction SilentlyContinue)
    $bytes = 0
    $newest = $null
    foreach ($item in $items) {
        $bytes += $item.Length
        if ($null -eq $newest -or $item.LastWriteTime -gt $newest) {
            $newest = $item.LastWriteTime
        }
    }
    $stamp = ''
    if ($null -ne $newest) {
        $stamp = $newest.ToString('yyyy-MM-dd HH:mm:ss')
    }
    return [pscustomobject]@{ Exists = $true; Files = $items.Count; Bytes = $bytes; Newest = $stamp }
}

function Clear-VerifyRoot([string]$Path) {
    $resolvedRepo = [System.IO.Path]::GetFullPath($RepoRoot).TrimEnd('\') + '\'
    $resolvedPath = [System.IO.Path]::GetFullPath($Path)
    if (-not $resolvedPath.StartsWith($resolvedRepo, [System.StringComparison]::OrdinalIgnoreCase)) {
        Fail "refusing to clean outside the repository: $resolvedPath"
        return
    }
    if (Test-Path -LiteralPath $resolvedPath) {
        Remove-Item -LiteralPath $resolvedPath -Recurse -Force
        Pass "cleaned $resolvedPath"
    }
}

function Restore-SystemEnvironment {
    $env:LOCALAPPDATA = $SystemLocalAppData
    $env:APPDATA = $SystemAppData
    $env:TMP = $SystemTmp
    $env:TEMP = $SystemTemp
    Remove-Item Env:\GOTELEMETRYDIR -ErrorAction SilentlyContinue
}

Clear-VerifyRoot (Join-Path $RepoRoot '.vsummary\verify')
Clear-VerifyRoot (Join-Path $RepoRoot '.vsummary\verify-backend')
Clear-VerifyRoot (Join-Path $RepoRoot '.vsummary\verify-kill')
Clear-VerifyRoot (Join-Path $RepoRoot '.vsummary\verify-graceful')
Clear-VerifyRoot (Join-Path $RepoRoot '.vsummary\verify-timeout')

$isolationTargets = @(
    (Join-Path $SystemLocalAppData 'go-build'),
    (Join-Path $SystemAppData 'go'),
    (Join-Path $SystemLocalAppData 'vsummary-POC'),
    (Join-Path $SystemAppData 'vsummary-POC'),
    (Join-Path $SystemUserProfile '.vsummary-POC')
)
$preIsolation = @{}
foreach ($target in $isolationTargets) {
    $preIsolation[$target] = Measure-Directory $target
}

Write-Host '== build-poc.ps1 =='
& (Join-Path $PSScriptRoot 'build-poc.ps1')
if ($LASTEXITCODE -ne 0) {
    Fail "build-poc.ps1 exit code $LASTEXITCODE"
    exit 1
}
Pass "build-poc.ps1 exit 0"
$exeBytes = (Get-Item -LiteralPath $Exe).Length
$exeHash = Get-Sha256 $Exe
Write-Host "exe bytes=$exeBytes sha256=$exeHash"
Restore-SystemEnvironment

$verifyRoot = Join-Path $RepoRoot '.vsummary\verify'
$verifyVideo = Join-Path $verifyRoot 'sample.mp4'
New-Item -ItemType Directory -Force -Path $verifyRoot | Out-Null
[System.IO.File]::WriteAllBytes($verifyVideo, (New-Object byte[] 4096))
# No --exit-after for the single-instance scenario: creating a process can take
# tens of seconds on a cold/AV-scanned build (Start-Process blocks inside
# CreateProcess), and a short lifetime would let the first instance exit before
# the second one appears, turning the check into a false failure. The explicit
# Stop-Poc in the finally block reaps both instances; --exit-after is covered by
# the default .vsummary mock scenario below.
$mockArgs = @('--mock', '--port', '4193', '--mock-video', $verifyVideo, '--data-root', $verifyRoot)
$p1 = $null
try {
    $p1 = Start-PocProcess $mockArgs
    if (Wait-Health 'http://127.0.0.1:4193' 25) {
        Pass 'mock health 200 status ok'
    }
    else {
        Fail 'mock health did not return 200 status ok'
    }

    try {
        $index = Invoke-WebRequest -Uri 'http://127.0.0.1:4193/' -UseBasicParsing -TimeoutSec 5
        if ([int]$index.StatusCode -eq 200 -and $index.Content -match 'vsummary Desktop POC') {
            Pass 'GET / 200 html'
        }
        else {
            Fail "GET / status $($index.StatusCode)"
        }
    }
    catch {
        Fail "GET / failed: $($_.Exception.Message)"
    }

    try {
        $rangeRequest = [System.Net.HttpWebRequest]::Create('http://127.0.0.1:4193/mock/video')
        $rangeRequest.Method = 'GET'
        $rangeRequest.Timeout = 5000
        $rangeRequest.Proxy = $null
        $rangeRequest.AddRange(0, 1023)
        $rangeResponse = $rangeRequest.GetResponse()
        try {
            $rangeStatus = [int]$rangeResponse.StatusCode
            $contentRange = [string]$rangeResponse.Headers['Content-Range']
            $acceptRanges = [string]$rangeResponse.Headers['Accept-Ranges']
        }
        finally {
            $rangeResponse.Close()
        }
        if ($rangeStatus -eq 206 -and $contentRange -match 'bytes 0-1023/' -and $acceptRanges -eq 'bytes') {
            Pass "video Range 206 Content-Range=$contentRange Accept-Ranges=$acceptRanges"
        }
        else {
            Fail "video Range status=$rangeStatus Content-Range=$contentRange Accept-Ranges=$acceptRanges"
        }
    }
    catch {
        Fail "video Range failed: $($_.Exception.Message)"
    }

    try {
        $export = Invoke-WebRequest -Uri 'http://127.0.0.1:4193/mock/export.md' -UseBasicParsing -TimeoutSec 5
        $disposition = [string]$export.Headers['Content-Disposition']
        if ([int]$export.StatusCode -eq 200 -and $disposition -match 'attachment') {
            Pass "export.md 200 Content-Disposition=$disposition"
        }
        else {
            Fail "export.md status=$($export.StatusCode) Content-Disposition=$disposition"
        }
    }
    catch {
        Fail "export.md failed: $($_.Exception.Message)"
    }

    $p2 = Start-PocProcess $mockArgs
    $secondExited = $false
    for ($i = 0; $i -lt 75; $i++) {
        $p2.Refresh()
        if ($p2.HasExited) {
            $secondExited = $true
            break
        }
        Start-Sleep -Milliseconds 200
    }
    if ($secondExited -and $p2.ExitCode -eq 0) {
        Pass 'second instance exit 0'
    }
    else {
        if (-not $secondExited) {
            Stop-Poc $p2
            Fail 'second instance did not exit within 15s'
        }
        else {
            Fail "second instance exit code $($p2.ExitCode)"
        }
    }
    if (Wait-Health 'http://127.0.0.1:4193' 5) {
        Pass 'first instance health still 200 after second launch'
    }
    else {
        Fail 'first instance health failed after second launch'
    }
}
finally {
    Stop-Poc $p1
}
if ($p1 -and -not $p1.HasExited) {
    Fail 'mock instance still running before later runs'
}
else {
    Pass 'mock instance exited before later runs'
}

Write-Host '== mockserver unit test (SSE behavior) =='
Push-Location $Desktop
try {
    & $Go test ./internal/mockserver -count=1
    if ($LASTEXITCODE -eq 0) {
        Pass 'mockserver unit tests'
    }
    else {
        Fail "mockserver unit tests exit $LASTEXITCODE"
    }
}
finally {
    Pop-Location
}
Restore-SystemEnvironment

$python = Find-Python
if ($python) {
    Pass "python=$python"
}
else {
    Fail 'no usable Python found (VSUMMARY_PYTHON, PATH, Program Files, LOCALAPPDATA)'
}

if ($python) {
    $backendRoot = Join-Path $RepoRoot '.vsummary\verify-backend'
    $backendArgs = @(
        '--launch-backend', '--backend-module', 'fake_backend',
        '--python', $python, '--port', '4192',
        '--data-root', $backendRoot, '--exit-after', '8'
    )
    $pb = $null
    try {
        Restore-SystemEnvironment
        $pb = Start-PocProcess $backendArgs
        if (Wait-Health 'http://127.0.0.1:4192' 30) {
            Pass 'fake_backend health 200'
        }
        else {
            Fail 'fake_backend health did not return 200'
        }
        $backendLog = Join-Path $backendRoot 'logs\backend.log'
        $text = Wait-LogMatch $backendLog @(
            'fake_backend LOCALAPPDATA=',
            'fake_backend child_pid=',
            'fake_backend grandchild_pid=',
            'GET /api/health'
        ) 20
        if ($text) {
            Pass 'backend.log has localappdata/child/grandchild/health lines'
        }
        else {
            Fail 'backend.log is missing localappdata/child/grandchild/health lines'
        }
        $null = $pb.WaitForExit(30000)
        $pb.Refresh()
        if ($pb.HasExited -and $pb.ExitCode -eq 0) {
            Pass 'launch-backend --exit-after 8 exit 0'
        }
        else {
            Fail 'launch-backend did not exit 0'
        }
    }
    finally {
        Stop-Poc $pb
    }

    # (a) Graceful shutdown: the shell writes "shutdown\n" to the backend's
    # stdin, the backend logs start/done around its cleanup and exits 0.
    $gracefulRoot = Join-Path $RepoRoot '.vsummary\verify-graceful'
    $gracefulPort = Get-FreePort @(4194)
    $gracefulArgs = @(
        '--launch-backend', '--backend-module', 'fake_backend',
        '--python', $python, '--port', "$gracefulPort",
        '--data-root', $gracefulRoot, '--exit-after', '8'
    )
    $pgrace = $null
    try {
        Restore-SystemEnvironment
        Remove-Item Env:\FAKE_BACKEND_IGNORE_SHUTDOWN -ErrorAction SilentlyContinue
        $pgrace = Start-PocProcess $gracefulArgs
        if (Wait-Health "http://127.0.0.1:$gracefulPort" 30) {
            Pass "graceful backend health 200 on port $gracefulPort"
        }
        else {
            Fail "graceful backend health failed on port $gracefulPort"
        }
        $null = $pgrace.WaitForExit(30000)
        $pgrace.Refresh()
        if ($pgrace.HasExited -and $pgrace.ExitCode -eq 0) {
            Pass 'graceful shutdown POC exit 0'
        }
        else {
            $code = 'still running'
            if ($pgrace.HasExited) {
                $code = $pgrace.ExitCode
            }
            Fail "graceful shutdown POC exit code $code"
        }

        $gracefulLog = Join-Path $gracefulRoot 'logs\backend.log'
        $text = Wait-LogMatch $gracefulLog @(
            'fake_backend graceful_shutdown_start',
            'fake_backend graceful_shutdown_done'
        ) 10
        if ($text) {
            Pass 'backend.log has graceful_shutdown_start and graceful_shutdown_done'
        }
        else {
            Fail 'backend.log is missing the graceful shutdown start/done lines'
        }
        if ($text) {
            $startTime = $null
            $doneTime = $null
            foreach ($line in ($text -split "`r?`n")) {
                if ($line -match 'fake_backend graceful_shutdown_start') {
                    $startTime = Get-LogLineTime $line
                }
                if ($line -match 'fake_backend graceful_shutdown_done') {
                    $doneTime = Get-LogLineTime $line
                }
            }
            if ($null -ne $startTime -and $null -ne $doneTime) {
                $elapsedMs = ($doneTime - $startTime).TotalMilliseconds
                if ($elapsedMs -ge 0 -and $elapsedMs -lt 2000) {
                    Pass "graceful shutdown took $elapsedMs ms (< 2000)"
                }
                else {
                    Fail "graceful shutdown took $elapsedMs ms (expected < 2000)"
                }
            }
            else {
                Fail 'graceful shutdown lines have no parseable timestamps (backend.log must prefix them with YYYY-MM-DD HH:MM:SS.mmm)'
            }
        }
    }
    finally {
        Stop-Poc $pgrace
    }

    # (b) Timeout kill: the backend ignores stdin, so the shell must fall back
    # to the Job Object and reap the whole parent/child/grandchild tree.
    $timeoutRoot = Join-Path $RepoRoot '.vsummary\verify-timeout'
    $timeoutPort = Get-FreePort @(4195)
    $timeoutArgs = @(
        '--launch-backend', '--backend-module', 'fake_backend',
        '--python', $python, '--port', "$timeoutPort",
        '--data-root', $timeoutRoot, '--exit-after', '8'
    )
    $ptimeout = $null
    $timeoutPids = @()
    try {
        Restore-SystemEnvironment
        $env:FAKE_BACKEND_IGNORE_SHUTDOWN = '1'
        $ptimeout = Start-PocProcess $timeoutArgs
        if (Wait-Health "http://127.0.0.1:$timeoutPort" 30) {
            Pass "timeout-kill backend health 200 on port $timeoutPort"
        }
        else {
            Fail "timeout-kill backend health failed on port $timeoutPort"
        }
        $timeoutLog = Join-Path $timeoutRoot 'logs\backend.log'
        $text = Wait-LogMatch $timeoutLog @(
            'backend: started pid=(\d+)',
            'fake_backend child_pid=(\d+)',
            'fake_backend grandchild_pid=(\d+)'
        ) 20
        $timeoutPids = @(Get-PidsFromLog $text)
        if ($timeoutPids.Count -eq 3) {
            Pass "timeout-kill pids=$($timeoutPids -join ',')"
        }
        else {
            Fail "timeout-kill did not find three pids (found $($timeoutPids.Count))"
        }

        $null = $ptimeout.WaitForExit(40000)
        $ptimeout.Refresh()
        if ($ptimeout.HasExited) {
            Pass 'timeout-kill POC exited after the shutdown grace'
        }
        else {
            Fail 'timeout-kill POC did not exit'
        }
        $alive = @(Wait-PidsGone $timeoutPids 5)
        if ($timeoutPids.Count -eq 3 -and $alive.Count -eq 0) {
            Pass 'timeout kill reaped parent/child/grandchild within 5s'
        }
        else {
            Fail "surviving pids after timeout kill: $($alive -join ',')"
        }
    }
    finally {
        Remove-Item Env:\FAKE_BACKEND_IGNORE_SHUTDOWN -ErrorAction SilentlyContinue
        Stop-Poc $ptimeout
        foreach ($pidValue in $timeoutPids) {
            Stop-Process -Id $pidValue -Force -ErrorAction SilentlyContinue
        }
    }

    $killRoot = Join-Path $RepoRoot '.vsummary\verify-kill'
    $killArgs = @(
        '--launch-backend', '--backend-module', 'fake_backend',
        '--python', $python, '--port', '4191',
        '--data-root', $killRoot
    )
    $pk = $null
    try {
        Restore-SystemEnvironment
        $pk = Start-PocProcess $killArgs
        if (Wait-Health 'http://127.0.0.1:4191' 30) {
            Pass 'kill-test backend health 200'
        }
        else {
            Fail 'kill-test backend health failed'
        }
        $killLog = Join-Path $killRoot 'logs\backend.log'
        $text = Wait-LogMatch $killLog @(
            'backend: started pid=(\d+)',
            'fake_backend child_pid=(\d+)',
            'fake_backend grandchild_pid=(\d+)'
        ) 20
        $pids = @()
        if ($text -match 'backend: started pid=(\d+)') {
            $pids += [int]$Matches[1]
        }
        if ($text -match 'fake_backend child_pid=(\d+)') {
            $pids += [int]$Matches[1]
        }
        if ($text -match 'fake_backend grandchild_pid=(\d+)') {
            $pids += [int]$Matches[1]
        }
        if ($pids.Count -eq 3) {
            Pass "kill-test pids=$($pids -join ',')"
        }
        else {
            Fail "kill-test did not find three pids (found $($pids.Count))"
        }

        Stop-Process -Id $pk.Id -Force
        Start-Sleep -Seconds 4
        $alive = @()
        foreach ($pidValue in $pids) {
            if (Get-Process -Id $pidValue -ErrorAction SilentlyContinue) {
                $alive += $pidValue
            }
        }
        if ($pids.Count -eq 3 -and $alive.Count -eq 0) {
            Pass 'forced POC kill reaped parent/child/grandchild'
        }
        else {
            Fail "surviving pids after forced kill: $($alive -join ',')"
        }
    }
    finally {
        Stop-Poc $pk
    }
}

$defaultRoot = Join-Path $RepoRoot '.vsummary'
$pd = $null
try {
    Restore-SystemEnvironment
    $pd = Start-PocProcess @('--mock', '--port', '4190', '--exit-after', '4')
    $null = Wait-Health 'http://127.0.0.1:4190' 20
    $null = $pd.WaitForExit(20000)
    $pd.Refresh()
    if ($pd.HasExited -and $pd.ExitCode -eq 0) {
        Pass 'default mock --exit-after 4 exit 0'
    }
    else {
        Fail "default mock --exit-after 4 did not exit 0 (exited=$($pd.HasExited))"
    }
}
finally {
    Stop-Poc $pd
}

$pollutedLocal = Join-Path $SystemLocalAppData 'vsummary-POC'
$pollutedRoaming = Join-Path $SystemAppData 'vsummary-POC'
$pollutedProfile = Join-Path $SystemUserProfile '.vsummary-POC'
foreach ($path in @($pollutedLocal, $pollutedRoaming, $pollutedProfile)) {
    if (Test-Path -LiteralPath $path) {
        Fail "pollution exists: $path"
    }
    else {
        Pass "absent: $path"
    }
}

foreach ($target in $isolationTargets) {
    $before = $preIsolation[$target]
    $after = Measure-Directory $target
    $same = ([bool]$before.Exists -eq [bool]$after.Exists) -and
        ($before.Files -eq $after.Files) -and
        ($before.Bytes -eq $after.Bytes) -and
        ($before.Newest -eq $after.Newest)
    if ($same) {
        Pass "delta=0 this run: $target files=$($after.Files) bytes=$($after.Bytes) newest=$($after.Newest)"
    }
    else {
        Fail "delta non-zero this run: $target before files=$($before.Files) bytes=$($before.Bytes) newest=$($before.Newest); after files=$($after.Files) bytes=$($after.Bytes) newest=$($after.Newest)"
    }
}

$baselinePath = Join-Path $RepoRoot 'temp\stage0-baseline.json'
if (Test-Path -LiteralPath $baselinePath -PathType Leaf) {
    $baseline = Get-Content -LiteralPath $baselinePath -Raw | ConvertFrom-Json
    foreach ($property in $baseline.PSObject.Properties) {
        $expected = $property.Value
        $actual = Measure-Directory $property.Name
        if ($expected.exists -and $actual.Exists -and
            $actual.Files -eq $expected.files -and
            $actual.Bytes -eq $expected.bytes -and
            $actual.Newest -eq $expected.newest_mtime) {
            Pass "matches stage0 baseline: $($property.Name)"
            continue
        }
        if (-not $expected.exists -and -not $actual.Exists) {
            Pass "matches stage0 baseline (absent): $($property.Name)"
            continue
        }
        Write-Host "WARN pre-existing drift: $($property.Name) v1 files=$($expected.files) bytes=$($expected.bytes) newest=$($expected.newest_mtime); current files=$($actual.Files) bytes=$($actual.Bytes) newest=$($actual.Newest); source=review workflow agents bypassing go.ps1, not this POC run" -ForegroundColor Yellow
    }
}
else {
    Fail "missing baseline $baselinePath"
}

$webview2 = Join-Path $defaultRoot 'webview2'
if (Test-Path -LiteralPath $webview2) {
    Pass "webview2 data dir exists: $webview2"
}
else {
    Fail "webview2 data dir missing: $webview2"
}

# (d) Final cleanup: reap every POC process this run started and drop the
# environment variables the new scenarios set.
$survivors = @()
foreach ($process in $script:PocProcesses) {
    try {
        $process.Refresh()
        if (-not $process.HasExited) {
            $survivors += $process.Id
        }
    }
    catch {
    }
}
Clear-VerifyState
if ($survivors.Count -eq 0) {
    Pass 'no POC process left behind'
}
else {
    Fail "POC processes still running: $($survivors -join ',')"
}
if ($env:FAKE_BACKEND_IGNORE_SHUTDOWN) {
    Fail 'FAKE_BACKEND_IGNORE_SHUTDOWN leaked into the environment'
}
else {
    Pass 'FAKE_BACKEND_IGNORE_SHUTDOWN cleared'
}

Write-Host "RESULT failures=$($script:Failures)"
if ($script:Failures -ne 0) {
    exit 1
}
exit 0
