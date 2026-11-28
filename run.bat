@echo off
rem ============================================================
rem  MiCamReplay launcher  (ASCII only on purpose:
rem  cmd reads bat files in the OEM code page, so keep it ASCII
rem  and let server.py print the Chinese banner instead.)
rem ============================================================
setlocal
cd /d "%~dp0"
chcp 65001 >nul
title MiCamReplay

set "PYEXE=python"
where py >nul 2>nul
if not errorlevel 1 set "PYEXE=py -3"

%PYEXE% -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul
if errorlevel 1 goto nopython

rem --- already running? then just bring the page up ---
%PYEXE% -c "import socket,sys; s=socket.socket(); s.settimeout(0.4); sys.exit(0 if s.connect_ex(('127.0.0.1', 8765)) == 0 else 1)" >nul 2>nul
if not errorlevel 1 goto already

rem --- start the server (it opens the browser itself) ---
echo.
echo   MiCamReplay starting...  browser will open automatically at http://127.0.0.1:8765/
echo   Closing this window stops the whole program.
echo.
echo   LAN access (phone / tablet): run this file with argument  --host 0.0.0.0
echo   e.g.  run.bat --host 0.0.0.0
echo.

%PYEXE% server.py %*
set "CODE=%errorlevel%"

echo.
if "%CODE%"=="0" goto end
echo   [server exited] code %CODE%
echo   Common causes: port taken by another program, or the video folder is unreachable.
pause
goto end

:already
echo   MiCamReplay is already running, opening the page...
start "" http://127.0.0.1:8765/
timeout /t 2 >nul
goto end

:nopython
echo.
echo   [ERROR] Python 3.10+ not found.
echo   Install from https://www.python.org/downloads/ and tick "Add python.exe to PATH".
echo.
pause
exit /b 1

:end
endlocal
