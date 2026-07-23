@echo off
title IndiGo Canary Live Dashboard

echo.
echo  ╔═══════════════════════════════════════╗
echo  ║   IndiGo Canary Live Dashboard        ║
echo  ╚═══════════════════════════════════════╝
echo.

:: Check Node.js
node --version >nul 2>&1
if %errorlevel% neq 0 (
    echo  ERROR: Node.js not found.
    echo.
    echo  Please install Node.js from: https://nodejs.org
    echo  Download the LTS version, install it, then run this file again.
    echo.
    pause
    exit /b 1
)

echo  Node.js found: 
node --version
echo.

:: Install dependencies if node_modules missing
if not exist "proxy\node_modules" (
    echo  Installing dependencies (first time only — takes ~30 seconds)...
    cd proxy
    npm install --silent
    cd ..
    echo  Dependencies installed.
    echo.
)

:: Start the proxy
echo  Starting proxy server on http://localhost:4000 ...
echo  Opening dashboard in 4 seconds...
echo.
echo  ─────────────────────────────────────────
echo  KEEP THIS WINDOW OPEN.
echo  The dashboard needs this proxy to get live data.
echo  Press Ctrl+C to stop.
echo  ─────────────────────────────────────────
echo.

:: Open dashboard after 4 second delay
start /b cmd /c "timeout /t 4 /nobreak >nul && start dashboard\index.html"

:: Start proxy (blocking)
cd proxy
node src\server.js
