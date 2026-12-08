@echo off
setlocal
if exist "%~dp0env.bat" call "%~dp0env.bat"
cd /d "%~dp0nightjob"
python xlabs_night_job.py %*
