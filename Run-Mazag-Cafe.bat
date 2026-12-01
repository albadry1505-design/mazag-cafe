@echo off
chcp 65001 >nul
title Mazag Cafe - كافيه مزاج

set "APP_DIR=%~dp0"
set "PACKAGED_EXE=%APP_DIR%release\win-unpacked\Mazag Cafe.exe"

if exist "%PACKAGED_EXE%" (
    start "" "%PACKAGED_EXE%"
    exit /b 0
)

cd /d "%APP_DIR%"
if exist "%APP_DIR%node_modules\electron\dist\electron.exe" (
    start "" "%APP_DIR%node_modules\electron\dist\electron.exe" "%APP_DIR%"
    exit /b 0
)

echo [Mazag Cafe] Could not find Mazag Cafe.exe or Electron runtime.
echo Please run "npm install" first.
pause
exit /b 1
