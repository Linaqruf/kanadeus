@echo off
setlocal
cd /d "%~dp0"
title Kanadeus - Local studio
where node >nul 2>&1
if errorlevel 1 goto missing
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)"
if errorlevel 1 goto missing
if not exist "Studio.html" goto incomplete
if not exist "start.mjs" goto incomplete
node start.mjs --open
if errorlevel 1 (
  echo.
  echo Check if Kanadeus is already running. See START HERE.txt for help.
  pause
  exit /b 1
)
exit /b 0
:missing
echo Install Node.js 24 with npm from https://nodejs.org/en/download
echo Choose 24.x LTS from the version menu, then reopen this launcher.
echo You can open Studio.html directly to try the studio without Node.js.
pause
exit /b 1
:incomplete
echo Extract every file in the ZIP before opening Start Kanadeus.cmd.
pause
exit /b 1
