<#
.SYNOPSIS
  Build a FirstCut release: engine(s) + chunked parts + small Tauri installer.

.DESCRIPTION
  The ONE release path (2026-11-14). Replaces the hand-run mix of
  build-backend.bat (copied all 21 GB of models), deploy_engine.ps1 (dev
  redeploy) and zip_engine.py with fixed drive paths.

    1. stage TOPIQ/timm weights into models/weight_cache   (offline grading)
    2. build the React frontend
    3. build the engine(s) with FirstCut.spec, per flavor   (cuda | cpu)
    4. rename to curator-api.exe and split into curator-engine-NN.zip parts
       under release\engine\<version>\<flavor>\
    5. build the Tauri shell + NSIS installer with -EngineUrl BAKED IN

  Upload release\engine\<version>\ so that
      <EngineUrl>/<version>/<flavor>/curator-engine-01.zip
  is downloadable. The installer itself stays small; the shell downloads the
  right flavor for the machine on first launch (range-resume, lib.rs).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\build_release.ps1 -EngineUrl https://example.com/firstcut/engine
  powershell -ExecutionPolicy Bypass -File scripts\build_release.ps1 -EngineUrl http://127.0.0.1:8765 -Flavor cuda -SkipShell
#>
param(
  [Parameter(Mandatory = $true)][string]$EngineUrl,
  [ValidateSet('cuda', 'cpu', 'both')][string]$Flavor = 'both',
  [switch]$SkipEngine,
  [switch]$SkipShell
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$py = Join-Path $root 'venv\Scripts\python.exe'
$version = (Get-Content (Join-Path $root 'frontend\src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json).version
$EngineUrl = $EngineUrl.TrimEnd('/')
$out = Join-Path $root "release\engine\$version"
Write-Host "FirstCut $version  ->  engine URL $EngineUrl/$version/<flavor>/" -ForegroundColor Cyan

function Step($msg) { Write-Host "`n== $msg" -ForegroundColor Yellow }
function Check($what) { if ($LASTEXITCODE -ne 0) { throw "$what failed (exit $LASTEXITCODE)" } }

Step 'staging TOPIQ / backbone weights'
& $py scripts\stage_weight_cache.py; Check 'stage_weight_cache'

Step 'building the frontend'
Push-Location frontend; npm run build; Check 'npm run build'; Pop-Location

$flavors = if ($Flavor -eq 'both') { @('cuda', 'cpu') } else { @($Flavor) }
if (-not $SkipEngine) {
  foreach ($f in $flavors) {
    Step "building the $f engine"
    if ($f -eq 'cuda') {
      $env:FIRSTCUT_ENGINE_FLAVOR = 'cuda'
      & $py -m PyInstaller FirstCut.spec --noconfirm --distpath dist-release --workpath build-release
      Check 'PyInstaller (cuda)'
      $eng = Join-Path $root 'dist-release\FirstCut'
    } else {
      & $py scripts\build_engine_cpu.py; Check 'build_engine_cpu'
      $eng = Join-Path $root 'dist-cpu\FirstCut'
    }
    if (Test-Path "$eng\FirstCut.exe") { Move-Item "$eng\FirstCut.exe" "$eng\curator-api.exe" -Force }
    if (-not (Test-Path "$eng\curator-api.exe")) { throw "engine exe missing in $eng" }
    Set-Content "$eng\.flavor" $f
    Step "splitting the $f engine into parts"
    & $py scripts\zip_engine.py --flavor $f --src $eng --out (Join-Path $out $f); Check 'zip_engine'
  }
}
Remove-Item Env:FIRSTCUT_ENGINE_FLAVOR -ErrorAction SilentlyContinue

if (-not $SkipShell) {
  Step 'building the installer (Tauri + NSIS) with the engine URL baked in'
  $vcvars = 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat'
  if (-not (Test-Path $vcvars)) { throw "VS 2022 Build Tools not found: $vcvars" }
  $cargo = Join-Path $env:USERPROFILE '.cargo\bin'
  $cmd = "call `"$vcvars`" >nul && set PATH=$cargo;%PATH% && set FIRSTCUT_ENGINE_URL=$EngineUrl/$version && cd /d `"$root\frontend`" && npm run tauri -- build"
  cmd /c $cmd; Check 'tauri build'
  $nsis = Get-ChildItem "$root\frontend\src-tauri\target\release\bundle\nsis\*.exe" | Sort-Object LastWriteTime | Select-Object -Last 1
  Write-Host "`ninstaller: $($nsis.FullName)  ($([math]::Round($nsis.Length / 1MB)) MB)" -ForegroundColor Green
}
Write-Host "engine parts: $out" -ForegroundColor Green
Write-Host "upload so that $EngineUrl/$version/<flavor>/curator-engine-01.zip resolves." -ForegroundColor Green
