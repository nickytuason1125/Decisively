@echo off
REM Superseded 2026-11-14. This used to copy ALL of models\ (21 GB) next to
REM the engine and used a spec without the routers. The one release path is:
REM   powershell -ExecutionPolicy Bypass -File scripts\build_release.ps1 -EngineUrl <url>
echo build-backend.bat is retired. Use:
echo   powershell -ExecutionPolicy Bypass -File scripts\build_release.ps1 -EngineUrl ^<url^>
exit /b 1
