@echo off
rem ============================================================
rem  FirstCut-Fast -- one-click, low-memory, reliable launcher.
rem
rem  Does the work in scripts\start_firstcut.ps1, which:
rem   * stops ONLY previous FirstCut backends (never your other Python apps)
rem   * picks a free port if 8000 is taken
rem   * logs to logs\backend.log and shows the tail if startup fails
rem   * opens the browser on the port it actually got
rem  Profile: small encoder pinned, no local LLM, bounded decode memory.
rem  See LITE_MODE.md.
rem ============================================================
title FirstCut (Fast)
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start_firstcut.ps1"
if errorlevel 1 (
    echo.
    echo FirstCut did not start. See the messages above.
    pause
    exit /b 1
)
timeout /t 4 /nobreak >nul
