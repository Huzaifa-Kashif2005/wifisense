@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo WiFiSense needs Node.js. Install it from nodejs.org, then run this again. & pause & exit /b 1)
node tools\laptop-wifi.mjs
pause
