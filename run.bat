@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul

set "PYEXE=python"
where py >nul 2>nul && set "PYEXE=py -3"

%PYEXE% server.py %*
set "CODE=%errorlevel%"

echo.
if not "%CODE%"=="0" echo Server exited with code %CODE%.
pause
