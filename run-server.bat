@echo off
setlocal
if exist "%~dp0env.bat" call "%~dp0env.bat"
cd /d "%~dp0"
if not exist node_modules (
  echo installing dependencies...
  call npm install
)
node server.js
