@echo off
REM Starts the React (Vite) development server and opens the site in the browser.
cd /d "%~dp0"
where npm >nul 2>nul
if not %errorlevel%==0 (
  echo Node.js is required. Install it from https://nodejs.org and run this file again.
  pause
  goto :eof
)
if not exist node_modules (
  echo Installing packages, first run only...
  call npm install
)
call npm run dev -- --open
