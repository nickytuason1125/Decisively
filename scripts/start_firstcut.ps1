# FirstCut launcher - safe, port-aware, self-diagnosing.
#
# Why this exists: the old .bat files killed EVERY python.exe on the machine
# (taking down unrelated work) and failed with a bare "did not come up" when
# port 8000 was already held by something else. This script:
#   * stops ONLY previous FirstCut backends (matched by command line / port owner)
#   * picks the next free port if 8000 belongs to a foreign program
#   * writes backend output to logs\backend.log and prints its tail on failure
#   * detects an early crash instead of waiting out the whole timeout
#   * opens the browser on the port it actually got
param(
    [switch]$Lite = $true,
    [int]$Port = 8000,
    [int]$TimeoutSec = 120
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$py = Join-Path $root 'venv\Scripts\python.exe'
if (-not (Test-Path $py)) { Write-Host 'ERROR: no venv found. Run Setup.bat once first.' -ForegroundColor Red; exit 1 }
if (-not (Test-Path (Join-Path $root 'frontend\dist\index.html'))) {
    Write-Host 'ERROR: the UI is not built. Run: cd frontend; npm run build' -ForegroundColor Red; exit 1
}

# --- environment: light, cloud-first, bounded memory -------------------------
$env:FIRSTCUT_LOCAL_LLM = '0'
$env:PYTHONUNBUFFERED   = '1'
if ($Lite) {
    $env:SIGLIP_TIER           = 'low'
    $env:FIRSTCUT_LITE         = '1'
    $env:FIRSTCUT_IQA_CHUNK    = '64'
    $env:FIRSTCUT_GATE_WORKERS = '2'
}

# --- 1. stop previous FirstCut backends only ---------------------------------
Write-Host '[1/4] Stopping previous FirstCut backends (other programs are left alone)...'
$mine = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    ($_.Name -match '^(python|pythonw|curator-api)\.exe$') -and
    ($_.CommandLine -match 'server_impl|local_launcher|curator-api|grade_worker|encode_worker|iqa_worker') -and
    ($_.CommandLine -notmatch 'run_watchdog')
}
foreach ($p in $mine) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
if ($mine) { Start-Sleep -Seconds 2 }

# --- 2. choose a free port ---------------------------------------------------
function Test-PortFree([int]$p) {
    -not (Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue)
}
$chosen = $null
foreach ($candidate in $Port..($Port + 10)) {
    if (Test-PortFree $candidate) { $chosen = $candidate; break }
}
if (-not $chosen) { Write-Host "ERROR: ports $Port-$($Port + 10) are all busy." -ForegroundColor Red; exit 1 }
if ($chosen -ne $Port) {
    Write-Host "      Port $Port is used by another program - using $chosen instead." -ForegroundColor Yellow
}

# --- 3. start the backend with a log ----------------------------------------
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log    = Join-Path $logDir 'backend.log'
$errLog = Join-Path $logDir 'backend.err.log'
Write-Host "[2/4] Starting the FirstCut backend on port $chosen..."
$proc = Start-Process -FilePath $py `
    -ArgumentList @('-m', 'uvicorn', 'server_impl:app', '--host', '127.0.0.1', '--port', "$chosen") `
    -WorkingDirectory $root -WindowStyle Minimized -PassThru `
    -RedirectStandardOutput $log -RedirectStandardError $errLog

# --- 4. wait for readiness, noticing early crashes ---------------------------
Write-Host '[3/4] Waiting for it to come up...'
$ready = $false
$deadline = (Get-Date).AddSeconds($TimeoutSec)
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 2
    if ($proc.HasExited) { break }
    try {
        $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Headers @{ 'X-Requested-With' = 'FirstCut' } `
             -Uri "http://127.0.0.1:$chosen/api/whoami"
        if ($r.StatusCode -eq 200) { $ready = $true; break }
    } catch { }
}

if (-not $ready) {
    Write-Host ''
    if ($proc.HasExited) {
        Write-Host "ERROR: the backend exited early (code $($proc.ExitCode)). Last log lines:" -ForegroundColor Red
    } else {
        Write-Host "ERROR: the backend did not answer within $TimeoutSec s. Last log lines:" -ForegroundColor Red
    }
    foreach ($f in @($errLog, $log)) {
        if (Test-Path $f) { Get-Content $f -Tail 15 | ForEach-Object { Write-Host "  $_" } }
    }
    Write-Host "Full logs: $logDir" -ForegroundColor Yellow
    exit 1
}

Write-Host "[4/4] Opening FirstCut at http://127.0.0.1:$chosen ..."
Start-Process "http://127.0.0.1:$chosen"
Write-Host ''
Write-Host 'FirstCut is running. Keep the minimized "FirstCut backend" window open; close it to quit.'
Write-Host "Logs: $logDir\backend.log"
exit 0
